import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { cleanAddress, customerId, isValidAddress } from './address.ts';

const sha256 = (text: string) => Promise.resolve(createHash('sha256').update(text).digest('hex'));

describe('EC-004 AC-1: cleaning an address', () => {
  it('removes outer spaces and capitals', () => {
    expect(cleanAddress(' Ana@Example.COM ')).toBe('ana@example.com');
  });

  it('gives every spelling of an address the same customer ID', async () => {
    const id = await customerId('ana@example.com', sha256);
    expect(id).toBe(await sha256('ana@example.com'));
    expect(await customerId(' Ana@Example.COM ', sha256)).toBe(id);
  });

  it('keeps an address with a "+" part separate', async () => {
    expect(cleanAddress('ana+shop@example.com')).toBe('ana+shop@example.com');
    expect(await customerId('ana+shop@example.com', sha256)).not.toBe(
      await customerId('ana@example.com', sha256),
    );
  });
});

describe('EC-004 AC-2: checking an address', () => {
  it.each(['ana', 'ana@', 'ana@example', 'a b@example.com', ''])('refuses "%s"', (address) => {
    expect(isValidAddress(address)).toBe(false);
  });

  it.each([
    '@example.com',
    'ana@.com',
    'ana@example.',
    'ana@example..com',
    'ana@exam_ple.com',
    'ana@mia@example.com',
    'Ana@example.com',
    'ana@example.com,mia@example.com',
    'ana <ana@example.com>',
    'ana@example.com\nmia@example.com',
    'aná@example.com',
  ])('refuses "%s"', (address) => {
    expect(isValidAddress(address)).toBe(false);
  });

  it.each([
    'ana@example.com',
    'a@b.test',
    'ana+shop@example.com',
    "ana.o'neil_1@mail.my-shop.example.com",
  ])('accepts "%s"', (address) => {
    expect(isValidAddress(address)).toBe(true);
  });

  it('accepts up to 254 characters', () => {
    const domain = '@example.com';
    const longest = 'a'.repeat(254 - domain.length) + domain;
    expect(isValidAddress(longest)).toBe(true);
    expect(isValidAddress(`a${longest}`)).toBe(false);
  });
});
