import { expect, it } from 'vitest';
import { fromBase64, toBase64 } from './base64.ts';

it.each([
  ['nothing', [], ''],
  ['one byte', [255], '/w=='],
  ['the start of a JPEG', [0xff, 0xd8, 0xff, 0], '/9j/AA=='],
])('writes and reads %s', (_name, bytes, expected) => {
  expect(toBase64(new Uint8Array(bytes))).toBe(expected);
  expect(fromBase64(expected)).toEqual(new Uint8Array(bytes));
});

it('keeps every possible byte', () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  expect(new Uint8Array(Buffer.from(toBase64(bytes), 'base64'))).toEqual(bytes);
  expect(fromBase64(toBase64(bytes))).toEqual(bytes);
});

it.each([
  ['a missing end', '/w'],
  ['a wrong length', '/9j/A'],
  ['a space', '/9 j/AA=='],
  ['another alphabet', '_9j_AA=='],
  ['bits that mean nothing', '/x=='],
  ['another text', 'é'],
])('EC-046: reads nothing from a text with %s', (_name, text) => {
  expect(fromBase64(text)).toBeUndefined();
});
