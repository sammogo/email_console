import { expect, it } from 'vitest';
import { isSame } from './is-same.ts';

it.each<[string, unknown, unknown]>([
  ['texts', 'a', 'a'],
  ['nothing', undefined, undefined],
  ['objects in another order', { a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 }],
  ['a missing field', { a: 1, b: undefined }, { a: 1 }],
  ['bytes', new Uint8Array([1, 2]), new Uint8Array([1, 2])],
])('finds that %s are the same', (_name, a, b) => {
  expect(isSame(a, b)).toBe(true);
  expect(isSame(b, a)).toBe(true);
});

it.each<[string, unknown, unknown]>([
  ['texts', 'a', 'b'],
  ['kinds', 1, '1'],
  ['nothing and an object', null, {}],
  ['a text and an object', 'a', {}],
  ['a deep field', { a: { b: [1] } }, { a: { b: [2] } }],
  ['an extra field', { a: 1 }, { a: 1, b: 2 }],
  ['a longer list', ['a'], ['a', 'b']],
  ['another order in a list', ['a', 'b'], ['b', 'a']],
  ['bytes', new Uint8Array([1, 2]), new Uint8Array([1, 3])],
])('finds that %s are different', (_name, a, b) => {
  expect(isSame(a, b)).toBe(false);
  expect(isSame(b, a)).toBe(false);
});
