import { expect, it } from 'vitest';
import { randomBytes, sha256 } from './web-crypto.ts';

it('calculates the SHA-256 value of a text', async () => {
  // The published example for "abc".
  expect(await sha256('abc')).toBe(
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

it('EC-004 AC-5: returns other random bytes each time', () => {
  const codes = Array.from({ length: 100 }, () => randomBytes(16));
  expect(codes.every(({ length }) => length === 16)).toBe(true);
  expect(new Set(codes.map(String)).size).toBe(100);
});
