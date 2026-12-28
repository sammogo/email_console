import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeSuppressions } from '../../adapters/fakes/fake-suppressions.ts';
import {
  carryOver,
  checkRecipient,
  markBounced,
  readEntry,
  undoBounced,
  unsubscribe as unsubscribeCustomer,
  withUnsubscribe,
  type CurrentCustomers,
  type Suppression,
} from './do-not-send.ts';

const ANA = 'ana@example.com';
const FIRST = new Date('2026-01-05T09:00:00.000Z');
const LATER = new Date('2026-01-05T10:00:00.000Z');
const unsubscribed = { unsubscribedAt: FIRST, unsubscribedVia: 'owner' };
const bounced = { bouncedAt: FIRST };

describe('EC-006 AC-1: an address on the list', () => {
  it.each([
    ['unsubscribed', unsubscribed, ['unsubscribed']],
    ['bounced', bounced, ['bounced']],
    ['both', { ...bounced, ...unsubscribed }, ['unsubscribed', 'bounced']],
  ])('may not receive a campaign when %s', (_name, entry, reasons) => {
    expect(checkRecipient(ANA, entry)).toEqual({ mayReceive: false, reasons });
  });

  it('gives every reason when the address is also invalid', () => {
    expect(checkRecipient('ana@example', { ...unsubscribed, ...bounced })).toEqual({
      mayReceive: false,
      reasons: ['unsubscribed', 'bounced', 'invalid-address'],
    });
  });
});

describe('EC-006 AC-2: checking a customer', () => {
  it('may receive a campaign without an entry', () => {
    expect(checkRecipient(ANA, undefined)).toEqual({ mayReceive: true, reasons: [] });
  });

  it.each([
    ['damaged', 'damaged' as const],
    ['without any reason', {}],
  ])('may not when her entry is %s', (_name, entry) => {
    expect(checkRecipient(ANA, entry)).toEqual({ mayReceive: false, reasons: ['damaged-entry'] });
  });

  it.each(['', 'ana', 'Ana@example.com'])('may not with the address "%s"', (address) => {
    expect(checkRecipient(address, undefined)).toEqual({
      mayReceive: false,
      reasons: ['invalid-address'],
    });
  });
});

describe('EC-006 AC-2: reading a saved entry', () => {
  it.each([unsubscribed, bounced, { ...unsubscribed, ...bounced }])(
    'accepts valid fields (%#)',
    (data) => {
      expect(readEntry(data)).toEqual(data);
    },
  );

  it.each([
    ['an unsubscribe date that is text', { ...unsubscribed, unsubscribedAt: '2026-01-05' }],
    ['an empty unsubscribe date', { ...unsubscribed, unsubscribedAt: null }],
    ['no unsubscribe date', { unsubscribedVia: 'owner', ...bounced }],
    ['no way of unsubscribing', { unsubscribedAt: FIRST }],
    ['a wrong way of unsubscribing', { ...unsubscribed, unsubscribedVia: 1 }],
    ['a bounce date that is text', { bouncedAt: '2026-01-05' }],
    ['one valid and one empty date', { ...unsubscribed, bouncedAt: null }],
    ['no fields', {}],
  ])('reports %s as damaged', (_name, data) => {
    expect(readEntry(data)).toBe('damaged');
  });
});

describe('EC-007 AC-4: carrying the reasons over to a new address', () => {
  const both = { ...unsubscribed, ...bounced };
  it.each([
    ['nothing', undefined, undefined, undefined],
    ['an unsubscribe', unsubscribed, undefined, unsubscribed],
    ['a bounce', bounced, undefined, bounced],
    ['both', both, undefined, both],
    ['nothing to a blocked address', undefined, bounced, bounced],
    ['an unsubscribe to a bounced address', unsubscribed, bounced, both],
    [
      'both, but keeps the first unsubscribe of the new address',
      both,
      { unsubscribedAt: LATER, unsubscribedVia: 'link' },
      { ...bounced, unsubscribedAt: LATER, unsubscribedVia: 'link' },
    ],
    ['nothing certain from a damaged entry', 'damaged' as const, bounced, 'damaged'],
    ['nothing certain to a damaged entry', unsubscribed, 'damaged' as const, 'damaged'],
  ])('carries over %s', (_name, from, to, expected) => {
    expect(carryOver(from, to)).toStrictEqual(expected);
  });
});

describe('EC-010 AC-3, AC-5: unsubscribing by a file', () => {
  const imported = { unsubscribedAt: LATER, unsubscribedVia: 'import' };
  it.each([
    ['blocks an address', undefined, imported],
    ['keeps a bounce', bounced, { ...bounced, ...imported }],
    ['keeps the first unsubscribe', unsubscribed, unsubscribed],
    ['leaves a damaged entry as it is', 'damaged' as const, 'damaged'],
  ])('%s', (_name, entry, expected) => {
    expect(withUnsubscribe(entry, LATER, 'import')).toStrictEqual(expected);
  });
});

describe('changing the list', () => {
  const setUp = (entry?: Suppression | 'damaged') => {
    const suppressions = new FakeSuppressions();
    if (entry) suppressions.entries.set('ana-id', entry);
    const clock = new FakeClock(LATER.toISOString());
    const customers: CurrentCustomers = {
      changeEntries: ({ id }, change) => suppressions.update(id, change),
    };
    return { suppressions, clock, customers };
  };
  const unsubscribe = (services: ReturnType<typeof setUp>, id: string) =>
    unsubscribeCustomer(services, { id, linkCode: 'code' });

  it.each([
    ['marks as bounced', markBounced, undefined, { bouncedAt: LATER }],
    ['keeps the first bounce date', markBounced, bounced, bounced],
    ['adds a bounce', markBounced, unsubscribed, { ...unsubscribed, bouncedAt: LATER }],
    ['unsubscribes', unsubscribe, undefined, { unsubscribedAt: LATER, unsubscribedVia: 'owner' }],
    ['keeps the first unsubscribe date', unsubscribe, unsubscribed, unsubscribed],
    [
      'adds an unsubscribe',
      unsubscribe,
      bounced,
      { ...bounced, unsubscribedAt: LATER, unsubscribedVia: 'owner' },
    ],
    ['removes the entry with its only reason', undoBounced, bounced, undefined],
    ['keeps her unsubscribed', undoBounced, { ...unsubscribed, ...bounced }, unsubscribed],
    ['has nothing to undo', undoBounced, undefined, undefined],
    ['has no bounce to undo', undoBounced, unsubscribed, unsubscribed],
  ])('%s', async (_name, change, before, after) => {
    const services = setUp(before);
    expect(await change(services, 'ana-id')).toStrictEqual(after);
    expect(services.suppressions.entries.get('ana-id')).toStrictEqual(after);
    expect(services.suppressions.entries.size).toBe(after ? 1 : 0);
  });

  it.each([markBounced, unsubscribe, undoBounced])(
    'leaves a damaged entry as it is (%#)',
    async (change) => {
      const services = setUp('damaged');
      expect(await change(services, 'ana-id')).toBe('damaged');
      expect(services.suppressions.entries.get('ana-id')).toBe('damaged');
    },
  );
});
