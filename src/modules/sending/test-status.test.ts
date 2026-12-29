import { expect, it } from 'vitest';
import { isOpenTest, readTestStatus } from './test-status.ts';

it.each([
  ['waiting', { status: 'waiting' }, { status: 'waiting', isDelayed: false }],
  ['being sent', { status: 'sending' }, { status: 'waiting', isDelayed: false }],
  [
    'waiting for the daily limit',
    { status: 'waiting', isDelayed: true },
    { status: 'waiting', isDelayed: true },
  ],
  [
    'waiting with a damaged delay',
    { status: 'waiting', isDelayed: 'yes' },
    { status: 'waiting', isDelayed: false },
  ],
  ['sent', { status: 'sent', isDelayed: true }, { status: 'sent' }],
  ['uncertain', { status: 'uncertain', reason: 'run-stopped' }, { status: 'uncertain' }],
  // Nobody knows whether it was sent.
  ['unknown', { status: 'new' }, { status: 'uncertain' }],
  ['missing', {}, { status: 'uncertain' }],
])('EC-030: reads a test that is %s', (_name, data, expected) => {
  expect(readTestStatus(data)).toEqual(expected);
});

it.each([
  'cannot-be-built',
  'refused-by-gmail',
  'tried-3-times',
  'not-approved',
  'damaged-pictures',
])('EC-030: keeps the reason "%s"', (reason) => {
  expect(readTestStatus({ status: 'failed', reason })).toEqual({ status: 'failed', reason });
});

it.each(['new-reason', undefined])('EC-030: leaves out the unknown reason "%s"', (reason) => {
  const read = readTestStatus({ status: 'failed', reason });
  expect(read).toEqual({ status: 'failed', reason: undefined });
});

it('EC-030: only a test without a final status is open', () => {
  const all = ['waiting', 'sending', 'sent', 'failed', 'uncertain', undefined];
  expect(all.filter(isOpenTest)).toEqual(['waiting', 'sending']);
});
