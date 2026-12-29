import { expect, it, vi } from 'vitest';
import { unsubscribeByLink, type LinkRequests } from './link-requests.ts';

const lost = () => Promise.reject(new Error('No connection.'));
const answer = (value: boolean) => () => Promise.resolve(value);

it.each([
  ['AC-2: a saved request', answer(true), lost, 'unsubscribed'],
  ['AC-3: a request that was already saved', answer(false), answer(true), 'unsubscribed'],
  ['a saved request with a lost answer', lost, answer(true), 'unsubscribed'],
  ['AC-6: a code that belongs to nobody', answer(false), answer(false), 'wrong-link'],
  ['AC-7: a refusal with an unknown reason', answer(false), lost, 'failed'],
  ['AC-7: a request that was not saved', lost, answer(false), 'failed'],
  ['AC-7: no connection', lost, lost, 'failed'],
])('EC-025 %s', async (_name, save, exists, expected) => {
  const requests = { save: vi.fn<LinkRequests['save']>(save), exists: vi.fn(exists) };
  expect(await unsubscribeByLink(requests, 'code')).toBe(expected);
  expect(requests.save.mock.calls).toEqual([['code']]);
  expect(requests.exists.mock.calls).toEqual(_name.startsWith('AC-2') ? [] : [['code']]);
});
