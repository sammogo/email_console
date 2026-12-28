import { describe, expect, it } from 'vitest';
import { unsubscribeAll, unsubscribedAddresses, unsubscribedElsewhere } from './import-status.ts';

const ready = (number: number, email: string, status: string) => ({ number, email, status });
const problem = (number: number, email: string, status: string, reason: string) => ({
  ...ready(number, email, status),
  reason,
});
const find = (...rows: ReturnType<typeof ready>[]) => [
  ...unsubscribedAddresses({ ready: rows, problems: [] }, []),
];

describe('EC-010 AC-5: the status "Unsubscribed"', () => {
  it.each([
    'Unsubscribed',
    'unsubscribed',
    ' UNSUBSCRIBED ',
    '\u00a0Unsubscribed\t',
    '"Unsubscribed"',
    'Un-subscribed',
  ])('blocks the address with the status %j', (status) => {
    expect(find(ready(2, 'ana@example.com', status))).toEqual(['ana@example.com']);
  });

  it.each(['Subscribed', 'Never subscribed', '', ' ', 'Not unsubscribed', 'Unsubscribed?no'])(
    'EC-010 AC-4: does not block the address with the status %j',
    (status) => {
      expect(find(ready(2, 'ana@example.com', status))).toEqual([]);
    },
  );

  it('blocks an address once when any of its rows says so', () => {
    expect(
      find(
        ready(2, 'ana@example.com', 'Subscribed'),
        ready(3, 'mia@example.com', 'Subscribed'),
        ready(4, ' ANA@example.com', 'Unsubscribed'),
        ready(5, 'ana@example.com', 'unsubscribed'),
        ready(6, 'ana@example.com', ''),
      ),
    ).toEqual(['ana@example.com']);
  });
});

describe('EC-010 AC-5: "Unsubscribed" outside the status column', () => {
  const rows = [
    { number: 2, fields: ['ana@example.com', 'Subscribed', '', ' UNSUBSCRIBED '] },
    { number: 3, fields: ['mia@example.com', 'Unsubscribed', '', 'Unsubscribed'] },
    { number: 4, fields: ['zoe@example.com', '', 'Unsubscribed', 'Unsubscribed'] },
    { number: 5, fields: ['eva@example.com', 'Subscribed', '', 'Subscribed'] },
    { number: 6, fields: ['ida@example.com', '', '', '', 'Unsubscribed'] },
  ];
  const problems = [
    problem(4, 'zoe@example.com', '', 'name-too-long'),
    problem(6, 'ida@example.com', '', 'too-many-fields'),
  ];

  it.each([
    // Row 3 is blocked by its status, and row 6 by any of its fields.
    [1, { rows: 2, columns: [2, 3] }],
    [3, { rows: 0, columns: [] }],
    [undefined, { rows: 3, columns: [1, 2, 3] }],
  ])('counts the rows and columns when the status is column %s', (status, expected) => {
    expect(unsubscribedElsewhere({ problems }, rows, status)).toEqual(expected);
  });

  it('gives the columns in the order of the file', () => {
    expect(unsubscribedElsewhere({ problems: [] }, rows.slice(0, 3).reverse(), 1).columns).toEqual([
      2, 3,
    ]);
    const mixed = [
      { number: 2, fields: ['', '', 'Unsubscribed'] },
      { number: 3, fields: ['Unsubscribed'] },
    ];
    expect(unsubscribedElsewhere({ problems: [] }, mixed, 1)).toEqual({ rows: 2, columns: [0, 2] });
  });
});

it('EC-010 AC-3: unsubscribing several addresses returns only the changed entries', () => {
  const first = new Date('2026-01-01T09:00:00.000Z');
  const at = new Date('2026-01-05T09:00:00.000Z');
  const entries = [
    { id: 'open', entry: undefined },
    { id: 'bounced', entry: { bouncedAt: first } },
    { id: 'unsubscribed', entry: { unsubscribedAt: first, unsubscribedVia: 'owner' } },
    { id: 'damaged', entry: 'damaged' as const },
  ];
  const imported = { unsubscribedAt: at, unsubscribedVia: 'import' };
  expect(unsubscribeAll(entries, at)).toEqual([
    { id: 'open', entry: imported },
    { id: 'bounced', entry: { bouncedAt: first, ...imported } },
  ]);
});

describe('EC-010 AC-5: rows with a problem', () => {
  it('block a complete address, but nothing else', () => {
    const problems = [
      problem(2, ' ANA@example.com ', 'Unsubscribed', 'name-too-long'),
      problem(3, 'mia@', 'Unsubscribed', 'invalid-address'),
      problem(4, '', 'Unsubscribed', 'no-address'),
      problem(5, 'zoe@example.com', 'Subscribed', 'name-too-long'),
    ];
    // Another column can hold the address of someone else, so it does not count here.
    const rows = problems.map(({ number, email, status }) => ({
      number,
      fields: [email, status, 'friend@example.org'],
    }));
    expect([...unsubscribedAddresses({ ready: [], problems }, rows)]).toEqual(['ana@example.com']);
  });

  it('are searched in all fields when there are too many of them', () => {
    const problems = [
      problem(2, 'Lopez', 'ana@example.com', 'too-many-fields'),
      problem(3, 'mia@example.com', '', 'too-many-fields'),
      problem(4, 'zoe@example.com', '', 'too-many-fields'),
    ];
    const rows = [
      { number: 2, fields: ['Lopez', 'Ana', 'Dr.', ' Ana@example.com', ' UNSUBSCRIBED'] },
      { number: 3, fields: ['mia@example.com', 'Stone', 'Mia', '', 'Unsubscribed'] },
      { number: 4, fields: ['zoe@example.com', 'Lee', 'Zoe', '', 'Subscribed'] },
      { number: 5, fields: ['eva@example.com', 'Unsubscribed', '', ''] },
    ];
    expect([...unsubscribedAddresses({ ready: [], problems }, rows)]).toEqual([
      'ana@example.com',
      'mia@example.com',
    ]);
  });
});
