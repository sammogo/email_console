// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { FakeDailyLimit } from '../adapters/fakes/fake-daily-limit.ts';
import { DailyLimit } from './DailyLimit.tsx';

afterEach(cleanup);

const WARNING =
  'Google documents only 100 emails a day for free Gmail accounts. With a higher limit, Google may stop sending earlier.';
const SAVED = 'The daily limit was saved.';
const REFUSED = 'Please type a whole number from 1 to 400, using only the digits 0 to 9.';

const open = async (saved?: unknown) => {
  const dailyLimit = new FakeDailyLimit();
  dailyLimit.saved = saved;
  render(<DailyLimit services={{ dailyLimit }} />);
  await screen.findByLabelText('Emails per day');
  return dailyLimit;
};
const field = () => screen.getByLabelText<HTMLInputElement>('Emails per day');
const type = async (text: string) => {
  await userEvent.clear(field());
  if (text) await userEvent.type(field(), text);
};
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save limit' }));
const messages = () => screen.queryAllByRole('status').map(({ textContent }) => textContent);
const example = () => screen.getByText(/^Example:/).textContent;
const exampleOf = (limit: number, days: string) =>
  `Example: with ${limit} emails per day, a campaign with 1,000 emails takes ${days} days when nothing else is being sent.`;

it.each([
  ['nothing', undefined],
  ['a damaged limit', '150'],
])('EC-022 AC-1: shows 100 when %s is saved', async (_name, saved) => {
  await open(saved);
  expect(field().value).toBe('100');
  expect(example()).toBe(exampleOf(100, '10'));
  expect(messages()).toEqual([]);
});

it('EC-022 AC-4: warns before saving about more than 100, and still saves', async () => {
  const dailyLimit = await open();
  await type('150');
  expect(messages()).toEqual([WARNING]);
  expect(dailyLimit.saved).toBeUndefined();
  await save();
  expect(messages()).toEqual([WARNING, SAVED]);
  expect(dailyLimit.saved).toBe(150);

  cleanup();
  render(<DailyLimit services={{ dailyLimit }} />);
  expect((await screen.findByLabelText<HTMLInputElement>('Emails per day')).value).toBe('150');
  expect(messages()).toEqual([WARNING]);
});

it.each([
  ['100', []],
  ['101', [WARNING]],
  ['400', [WARNING]],
  ['401', [WARNING]],
  ['many', []],
])('EC-022 AC-4: the warning for a typed "%s"', async (typed, expected) => {
  await open();
  await type(typed);
  expect(messages()).toEqual(expected);
});

it('EC-022 AC-2: refuses a wrong limit, and keeps what was typed', async () => {
  const dailyLimit = await open(70);
  for (const typed of ['0', '401', '1e2', '']) {
    await type(typed);
    expect(screen.queryByRole('alert')).toBeNull();
    await save();
    expect(screen.getByRole('alert').textContent).toBe(REFUSED);
    expect(field().value).toBe(typed);
    expect(dailyLimit.saved).toBe(70);
  }
});

it('EC-022: the example follows a valid number, and otherwise shows the saved limit', async () => {
  await open(50);
  expect(example()).toBe(exampleOf(50, '20'));
  await type('400');
  expect(example()).toBe(exampleOf(400, '3'));
  await type('401');
  expect(example()).toBe(exampleOf(50, '20'));
  await type('1');
  expect(example()).toBe(exampleOf(1, '1,000'));
  await save();
  await type('');
  expect(example()).toBe(exampleOf(1, '1,000'));
});

it('EC-022: shows the number as it was saved, and does not call a new one saved', async () => {
  await open();
  await type(' 090 ');
  await save();
  expect(field().value).toBe('90');
  expect(messages()).toEqual([SAVED]);
  await type('80');
  expect(messages()).toEqual([]);
});

it('EC-022: explains a lost connection while loading and saving, and never shows 100', async () => {
  const dailyLimit = new FakeDailyLimit();
  dailyLimit.offline = true;
  render(<DailyLimit services={{ dailyLimit }} />);
  expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
  expect(screen.queryByLabelText('Emails per day')).toBeNull();
  expect(screen.queryByText(/100/)).toBeNull();

  dailyLimit.offline = false;
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByLabelText('Emails per day');
  await type('80');
  dailyLimit.offline = true;
  await save();
  expect(screen.getByRole('alert').textContent).toContain('internet connection');
  expect(field().value).toBe('80');
  expect(messages()).toEqual([]);
  expect(dailyLimit.saved).toBeUndefined();
});
