import { expect, it } from 'vitest';
import { pageTitle } from './page-title.ts';

it.each([
  ['Clients', 'Clients · Email Console'],
  ['  Groups ', 'Groups · Email Console'],
  ['   ', 'Email Console'],
  [undefined, 'Email Console'],
])('turns %j into %j', (page, expected) => {
  expect(pageTitle(page)).toBe(expected);
});
