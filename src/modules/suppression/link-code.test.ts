import { expect, it, vi } from 'vitest';
import { newLinkCode } from './link-code.ts';

it('EC-004 AC-5: writes 128 random bits as text that fits in a link', () => {
  const randomBytes = vi.fn((count: number) =>
    Uint8Array.from({ length: count }, (_, i) => i * 17),
  );
  expect(newLinkCode(randomBytes)).toBe('00112233445566778899aabbccddeeff');
  expect(randomBytes.mock.calls).toEqual([[16]]);
});
