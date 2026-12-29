import { expect, it } from 'vitest';
import { campaignOf, isRecipient, readStarted } from './left-behind.ts';

const ANA = { path: 'campaigns/one/recipients/ana', updateTime: '2026-01-05T09:00:00.123456Z' };
const read = (started: unknown) =>
  readStarted({ path: 'worker/state', updateTime: 'now', data: { started } });

it.each([
  [ANA.path, true],
  ['testEmails/one', false],
  ['campaigns/one', false],
  ['campaigns//recipients/ana', false],
  ['campaigns/one/recipients/', false],
  ['campaigns/one/recipients/ana/more', false],
  ['more/campaigns/one/recipients/ana', false],
])('EC-032: whether "%s" is a recipient: %s', (path, expected) => {
  expect(isRecipient(path)).toBe(expected);
});

it('EC-032: knows the campaign of a recipient', () => {
  expect(campaignOf(ANA.path)).toBe('campaigns/one');
});

it('EC-032: reads only whole entries, and only their two fields', () => {
  const damaged = [
    null,
    'ana',
    {},
    { path: ANA.path },
    { ...ANA, updateTime: 1 },
    { ...ANA, path: 1 },
    { ...ANA, path: 'customers/ana' },
  ];
  expect(read([...damaged, { ...ANA, more: 1 }])).toEqual([ANA]);
});

it('EC-032: names nobody without a list', () => {
  expect(readStarted(undefined)).toEqual([]);
  expect(read(undefined)).toEqual([]);
  expect(read('ana')).toEqual([]);
});
