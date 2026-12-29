import { expect, it } from 'vitest';
import { FakeCampaigns } from '../../adapters/fakes/fake-campaigns.ts';
import { readCounts, remaining, remainingInPaused, remainingInRunning } from './counts.ts';

const counts = { total: 20, sent: 8, failed: 3, uncertain: 2, skipped: 1 };

it('EC-042 AC-6: remaining is the total without all other numbers', () => {
  expect(remaining(counts)).toBe(6);
});

it('EC-042 AC-6: adds up all running campaigns', async () => {
  const campaigns = new FakeCampaigns();
  expect(await remainingInRunning(campaigns)).toBe(0);
  campaigns.running = [counts, { ...counts, sent: 10 }];
  expect(await remainingInRunning(campaigns)).toBe(10);
});

it('EC-032: adds up all paused campaigns separately, because they hold up nobody', async () => {
  const campaigns = new FakeCampaigns();
  campaigns.running = [counts];
  expect(await remainingInPaused(campaigns)).toBe(0);
  campaigns.paused = [
    { ...counts, sent: 13 },
    { ...counts, sent: 12 },
  ];
  expect(await remainingInPaused(campaigns)).toBe(3);
  expect(await remainingInRunning(campaigns)).toBe(6);
});

it.each([
  ['complete counts', counts, counts],
  [
    'missing and strange numbers',
    { total: 20, sent: '8', failed: null },
    { total: 20, sent: 0, failed: 0, uncertain: 0, skipped: 0 },
  ],
  ['no counts', undefined, { total: 0, sent: 0, failed: 0, uncertain: 0, skipped: 0 }],
])('EC-042: reads %s', (_name, data, expected) => {
  expect(readCounts(data)).toEqual(expected);
});
