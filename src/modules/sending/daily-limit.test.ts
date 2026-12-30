import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeCampaigns } from '../../adapters/fakes/fake-campaigns.ts';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeDailyLimit } from '../../adapters/fakes/fake-daily-limit.ts';
import { remainingInRunning } from '../campaigns/counts.ts';
import {
  daysToSend,
  estimateFinish,
  isDailyLimit,
  limitAfterRestore,
  readDailyLimit,
  readTyped,
  saveDailyLimit,
} from './daily-limit.ts';

afterEach(() => vi.unstubAllEnvs());

describe('EC-022 AC-1: reading the limit', () => {
  it.each([
    ['nothing', undefined],
    ['null', null],
    ['0', 0],
    ['a negative number', -5],
    ['part of an email', 2.5],
    ['401', 401],
    ['a text', '150'],
    ['no real number', Number.NaN],
  ])('is 100 when %s is saved', (_name, saved) => {
    expect(readDailyLimit(saved)).toBe(100);
  });

  it.each([1, 99, 150, 400])('keeps a saved %d', (saved) => {
    expect(readDailyLimit(saved)).toBe(saved);
  });

  it('never takes a failed read for 100', async () => {
    const dailyLimit = new FakeDailyLimit();
    expect(await dailyLimit.get()).toBe(100);
    dailyLimit.offline = true;
    await expect(dailyLimit.get()).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('EC-022 AC-2: saving the limit', () => {
  it.each([
    [0, false],
    [1, true],
    [400, true],
    [401, false],
    [-5, false],
    [2.5, false],
    ['100', false],
  ])('allows %j: %s', (value, allowed) => {
    expect(isDailyLimit(value)).toBe(allowed);
  });

  it.each([
    ['1', 1],
    ['400', 400],
    ['150', 150],
    [' 150 ', 150],
    ['0150', 150],
  ])('saves "%s" as %d', async (typed, limit) => {
    const dailyLimit = new FakeDailyLimit();
    expect(await saveDailyLimit({ dailyLimit }, typed)).toEqual({ status: 'saved', limit });
    expect(dailyLimit.saved).toBe(limit);
  });

  it.each([
    '0',
    '-5',
    '2.5',
    '401',
    'many',
    '',
    '   ',
    '1e2',
    '150.0',
    '+150',
    '１５０',
    '0x10',
    '1 50',
    '150 a day',
    '9'.repeat(400),
  ])('refuses "%s" and keeps the saved limit', async (typed) => {
    const dailyLimit = new FakeDailyLimit();
    dailyLimit.saved = 70;
    expect(await saveDailyLimit({ dailyLimit }, typed)).toEqual({ status: 'invalid' });
    expect(dailyLimit.saved).toBe(70);
  });
});

it.each([
  [300, 50, 50],
  [50, 300, 50],
  [300, undefined, 100],
  [70, undefined, 70],
  [300, 'damaged', 100],
])('EC-035: with %d in the backup and %s now, a restore makes it %d', (saved, now, expected) => {
  expect(limitAfterRestore(saved, now)).toBe(expected);
});

it.each([
  ['401', 401],
  ['0', 0],
  [' 7 ', 7],
  ['', undefined],
  ['-5', undefined],
  ['1e2', undefined],
])('EC-022: reads the typed "%s" as %s', (typed, expected) => {
  expect(readTyped(typed)).toBe(expected);
});

it.each([
  [1000, 100, 10],
  [1000, 400, 3],
  [1000, 1, 1000],
  [100, 100, 1],
  [101, 100, 2],
])('EC-022: %d emails with %d a day take %d days', (emails, limit, days) => {
  expect(daysToSend(emails, limit)).toBe(days);
});

describe('EC-022: the estimated finish date', () => {
  /** Year, month and day on the device of the owner. */
  const dayOf = (date: Date | undefined) =>
    date && [date.getFullYear(), date.getMonth() + 1, date.getDate()];
  const finish = (emails: number, now: Date, waitingFirst = 0) =>
    dayOf(estimateFinish({ emails, waitingFirst, limit: 100, now }));
  const january5 = new Date(2026, 0, 5, 9);

  it.each([
    [1, 5],
    [100, 5],
    [101, 6],
    [200, 6],
    [201, 7],
    [1413, 19],
  ])('AC-5: %d emails from January 5 are finished on January %d', (emails, day) => {
    expect(finish(emails, january5)).toEqual([2026, 1, day]);
  });

  it('AC-5: works with the time of a clock', () => {
    // In the middle of the day in UTC, so it is January 5 in nearly every time zone.
    expect(finish(101, new FakeClock('2026-01-05T11:00:00.000Z').now())).toEqual([2026, 1, 6]);
  });

  it('AC-6: the emails of other running campaigns come first', async () => {
    const campaigns = new FakeCampaigns();
    campaigns.running = [
      { total: 160, sent: 10, failed: 0, uncertain: 0, skipped: 0 },
      { total: 104, sent: 1, failed: 1, uncertain: 1, skipped: 1 },
    ];
    const waitingFirst = await remainingInRunning(campaigns);
    expect(waitingFirst).toBe(250);
    expect(finish(50, january5, waitingFirst)).toEqual([2026, 1, 7]);
    expect(finish(51, january5, waitingFirst)).toEqual([2026, 1, 8]);
  });

  it('is never earlier because of damaged counts of another campaign', () => {
    expect(finish(101, january5, -50)).toEqual([2026, 1, 6]);
  });

  it('AC-7: there is no date for 0 emails, also when others are waiting', () => {
    expect(finish(0, january5)).toBeUndefined();
    expect(finish(0, january5, 250)).toBeUndefined();
  });

  it.each([
    ['the end of a month', new Date(2026, 0, 31, 12), [2026, 2, 1]],
    ['the end of February', new Date(2026, 1, 28, 12), [2026, 3, 1]],
    ['February 29', new Date(2028, 1, 28, 12), [2028, 2, 29]],
    ['the end of a year', new Date(2026, 11, 31, 12), [2027, 1, 1]],
  ])('crosses %s', (_name, now, expected) => {
    expect(finish(200, now)).toEqual(expected);
  });

  it.each([
    // This day has 23 hours, so 24 hours later would be March 9.
    ['in spring', 'America/New_York', '2026-03-07T23:30', [2026, 3, 8]],
    // This day has 25 hours, so 24 hours later would still be November 1.
    ['in autumn', 'America/New_York', '2026-11-01T00:30', [2026, 11, 2]],
    // September 6 has no midnight here.
    ['at midnight', 'America/Santiago', '2026-09-05T12:00', [2026, 9, 6]],
  ])('a clock change %s does not shift the date', (_name, zone, start, expected) => {
    vi.stubEnv('TZ', zone);
    // Without a time zone in the text, this is the local time.
    expect(finish(200, new Date(start))).toEqual(expected);
  });

  it.each([
    'UTC',
    'Pacific/Pago_Pago',
    'America/New_York',
    'Pacific/Auckland',
    'Pacific/Kiritimati',
  ])('AC-5 and AC-6: count from the local day in %s', (zone) => {
    // The mutation tests can run in a worker thread, which ignores this and keeps its own zone.
    vi.stubEnv('TZ', zone);
    for (const time of ['00:00:00.000', '23:59:59.999']) {
      const start = new Date(`2026-01-05T${time}`);
      expect(finish(100, start)).toEqual([2026, 1, 5]);
      expect(finish(101, start)).toEqual([2026, 1, 6]);
      expect(finish(1413, start)).toEqual([2026, 1, 19]);
      expect(finish(50, start, 250)).toEqual([2026, 1, 7]);
    }
    // The same moment is already January 6 in the last two zones.
    const moment = new Date('2026-01-05T11:00:00.000Z');
    expect(finish(100, moment)).toEqual([2026, 1, moment.getDate()]);
  });
});
