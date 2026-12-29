import { expect, it } from 'vitest';
import { oneLine } from './one-line.ts';

it.each([
  ['a line break', 'Ana\r\n Lopez', 'Ana Lopez'],
  ['a line separator', 'Ana\u2028Lopez', 'Ana Lopez'],
  ['a control character', 'Ana\u0001Lopez', 'Ana Lopez'],
  ['ordinary spaces, which stay inside', '  Ana  Lopez ', 'Ana  Lopez'],
  ['only invisible characters', ' \u0001\n\u007f', ''],
])('EC-023: cleans %s', (_name, text, expected) => {
  expect(oneLine(text)).toBe(expected);
});
