import { expect, it, vi } from 'vitest';
import { codeFromLink, newLinkCode } from './link-code.ts';

const CODE = '00112233445566778899aabbccddeeff';

it('EC-004 AC-5: writes 128 random bits as text that fits in a link', () => {
  const randomBytes = vi.fn((count: number) =>
    Uint8Array.from({ length: count }, (_, i) => i * 17),
  );
  expect(newLinkCode(randomBytes)).toBe(CODE);
  expect(randomBytes.mock.calls).toEqual([[16]]);
});

it('EC-025 AC-1: finds the code of a link', () => {
  expect(codeFromLink(`#${CODE}`)).toBe(CODE);
  expect(codeFromLink('#test')).toBe('test');
});

it.each([
  '?utm_source=x',
  '&fbclid=abc123',
  '.',
  '%20',
  '%3E',
  ' ',
  '>',
  ')',
  '/',
  '=',
  '#top',
  '\u200b',
])('EC-025: ignores "%s" at the end of a link', (added) => {
  expect(codeFromLink(`#${CODE}${added}`)).toBe(CODE);
  expect(codeFromLink(`#test${added}`)).toBe('test');
});

it('EC-025: accepts a code that was changed to capitals', () => {
  expect(codeFromLink(`#${CODE.toUpperCase()}`)).toBe(CODE);
  expect(codeFromLink('#TEST')).toBe('test');
});

it('EC-025: never shortens a longer code to another one', () => {
  expect(codeFromLink(`#${CODE}0a`)).toBe(`${CODE}0a`);
});

it.each([
  ['nothing', ''],
  ['only "#"', '#'],
  ['no "#"', CODE],
  ['a code that is one character too short', `#${CODE.slice(1)}`],
  ['a letter after the code', `#${CODE}g`],
  ['a capital letter after the code', `#${CODE}Z`],
  ['something before the code', `#x${CODE}`],
  ['a gap in the code', `#${CODE.slice(0, 16)}=${CODE.slice(16)}`],
  ['another word', '#tester'],
  ['a digit after the test code', '#test1'],
])('EC-025 AC-6: finds no code in a link with %s', (_name, hash) => {
  expect(codeFromLink(hash)).toBeUndefined();
});
