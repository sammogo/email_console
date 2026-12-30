import { expect, it } from 'vitest';
import { toBase64 } from './base64.ts';

it.each([
  ['nothing', [], ''],
  ['one byte', [255], '/w=='],
  ['the start of a JPEG', [0xff, 0xd8, 0xff, 0], '/9j/AA=='],
])('writes %s', (_name, bytes, expected) => {
  expect(toBase64(new Uint8Array(bytes))).toBe(expected);
});

it('keeps every possible byte', () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  expect(new Uint8Array(Buffer.from(toBase64(bytes), 'base64'))).toEqual(bytes);
});
